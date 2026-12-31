/**
 * Pure helpers shared by the save path (src/lib/note-batch-save.ts), the capture action, and
 * the results page. No DB, no AI — everything here is unit-checkable.
 */
import { atLocalNoon } from "@/lib/interaction-date";
import { nameKey } from "@/lib/names/key";
import { listSummary, stripMarkdown } from "@/lib/plain-text";
import type { CaptureSourceKind, NoteBatchResult, ReminderDateBasis } from "@/db/schema";
import type { MentionMatchedBy } from "@/lib/mention-resolution";
import type { CaptureParseHints } from "@/lib/ai";

export type { CaptureSourceKind, NoteBatchResult, ReminderDateBasis };

const SOURCE_KIND_ORDER: CaptureSourceKind[] = ["voice", "photo", "calendar", "email", "file", "text"];

/**
 * Folds `normalizeCaptureInput`'s `sources` labels (`"voice:rec.wav"`, `"photos:2"`,
 * `"calendar:invite.ics"`, `"text"`...) into the kinds the capture history shows.
 *
 * The labels arrive back from the client with the save, so anything unrecognised is
 * dropped rather than stored: this is a display label and must never become a place to
 * write arbitrary strings. A save with no labels at all was typed, so it reads as text.
 */
export function captureSourceKinds(labels: readonly unknown[] | null | undefined): CaptureSourceKind[] {
  const kinds = new Set<CaptureSourceKind>();
  for (const label of labels ?? []) {
    if (typeof label !== "string") continue;
    const prefix = label.split(":")[0].trim().toLowerCase();
    if (prefix === "voice") kinds.add("voice");
    else if (prefix === "photos" || prefix === "photo") kinds.add("photo");
    else if (prefix === "calendar") kinds.add("calendar");
    else if (prefix === "email") kinds.add("email");
    // A bare "text" is what was typed or pasted; "text:notes.md" is an uploaded file.
    else if (prefix === "text") kinds.add(label.includes(":") ? "file" : "text");
    else if (prefix === "file") kinds.add("file");
  }
  if (!kinds.size) kinds.add("text");
  return SOURCE_KIND_ORDER.filter((k) => kinds.has(k));
}

/** How a capture arrived, as the history row's icon and label name it. */
export type CaptureMethod =
  | "notes"
  | "meeting"
  | "voice"
  | "scan"
  | "granola"
  | "drive"
  | "onedrive"
  | "notion"
  | "file"
  | "calendar"
  | "email"
  | "phone";

// "messy" and "api" are the typed-notes job; they say nothing the input labels do not.
const METHOD_BY_JOB: Partial<Record<string, CaptureMethod>> = {
  meeting: "meeting",
  voice: "voice",
  scan: "scan",
  phone: "phone",
  granola: "granola",
};
const METHOD_BY_KIND: Record<CaptureSourceKind, CaptureMethod> = {
  text: "notes",
  voice: "voice",
  photo: "scan",
  calendar: "calendar",
  email: "email",
  file: "file",
};

/**
 * Most specific evidence first: a stored meeting digest, then Granola provenance on the
 * saved interactions, then a cloud drive the job read from, then the job that produced the batch, then the input labels (the
 * only record a batch saved before capture jobs has).
 */
export function captureMethod(input: {
  meeting: boolean;
  granola: boolean;
  jobSource: string | null | undefined;
  /** The job's provenance tags; "cloud:google" / "cloud:microsoft" / "cloud:notion" mark a Drive / OneDrive doc or a Notion page. */
  jobTags?: readonly string[] | null;
  kinds: readonly CaptureSourceKind[];
}): CaptureMethod {
  if (input.meeting) return "meeting";
  if (input.granola) return "granola";
  if (input.jobTags?.includes("cloud:google")) return "drive";
  if (input.jobTags?.includes("cloud:microsoft")) return "onedrive";
  if (input.jobTags?.includes("cloud:notion")) return "notion";
  return (input.jobSource ? METHOD_BY_JOB[input.jobSource] : undefined) ?? METHOD_BY_KIND[input.kinds[0] ?? "text"];
}

/** The people a capture saved, in order, each once. */
export function captureAttendeeNames(participants: NoteBatchResult["participants"]): string[] {
  return [...new Set(participants.map((p) => p.name.trim()).filter(Boolean))];
}

// The calendar-seeded first line (`/capture?event=`, "Notes from “X” with …") and the
// Granola header ("Meeting: X"). "the meeting" is the seed's stand-in for an untitled event.
const NAMED_FIRST_LINE = /^(?:Notes from “(.+?)”|Meeting: (.+))/;

// "Met Dana Whitlock at the UNC career fair today, …" → "UNC career fair". Only "met <names> at"
// earns a place, and the place ends where the sentence moves on, so "at 3pm" and "talked at
// length" never title a note.
// ponytail: read from the note's wording because the saved batch does not keep the model's
// `met_at`; store that on the batch snapshot if this misses places people care about.
const MET_AT =
  /\b(?:[Mm]et|[Rr]an into|[Bb]umped into)(?:\s+(?:up\s+)?with)?(?:\s+(?:[A-Z][\w'’.-]*|and|&),?)*\s+at\s+(?:the\s+|an?\s+)?([A-Za-z][^.,;:!?\n()—–]*)/;
const PLACE_END =
  /\s+(?:who|where|when|and|but|so|because|about|to|on|in|for|with|after|before|during|she|he|they|we|i|today|yesterday|tonight|earlier|last|this)\b.*$/i;
const PLACE_SCAN_CHARS = 200;
const PLACE_MAX_CHARS = 40;

function notePlace(head: string): string | null {
  const place = head.slice(0, PLACE_SCAN_CHARS).match(MET_AT)?.[1].replace(PLACE_END, "").trim();
  if (!place || place.length < 3 || place.length > PLACE_MAX_CHARS) return null;
  return place.charAt(0).toUpperCase() + place.slice(1);
}

/**
 * The line a capture is recognised by in the history: the meeting's own name when it has
 * one, else where it happened and who it was with ("UNC career fair · A / B +1 more", or
 * "Note · A" when the note names no place), else the first reminder for a dates-only note
 * ("Board review 15th of October"), else nothing — the caller shows the method label instead.
 */
export function captureHistoryTitle(input: {
  meetingTitle?: string | null;
  head: string;
  names: readonly string[];
  reminders: readonly { title: string }[];
}): string | null {
  const meeting = input.meetingTitle?.trim();
  if (meeting) return meeting;
  const m = input.head.trimStart().match(NAMED_FIRST_LINE);
  const named = (m?.[1] ?? m?.[2])?.trim();
  if (named && named !== "the meeting") return named;
  const { names } = input;
  if (names.length) {
    const shown = names.slice(0, 2).join(" / ");
    return `${notePlace(input.head) ?? "Note"} · ${shown}${names.length > 2 ? ` +${names.length - 2} more` : ""}`;
  }
  return input.reminders[0]?.title.trim() || null;
}

/**
 * The meeting's summary, else the first per-person summary the save wrote, as plain text.
 * `listSummary`, so a meeting reads the same here as on /meetings.
 */
export function captureSummary(meetingSummary: string | null | undefined, personSummaries: readonly (string | null | undefined)[]): string | null {
  for (const s of [meetingSummary, ...personSummaries]) {
    const plain = listSummary(s);
    if (plain) return plain;
  }
  return null;
}

/** The first thing to do after this capture: a meeting action item, a note's, or a reminder. */
export function captureNextStep(result: Pick<NoteBatchResult, "meeting" | "actionItems" | "reminders">): string | null {
  // Optional chains throughout: `result` is a stored snapshot, and older batches predate keys.
  const first = result.meeting?.actionItems?.[0]?.text ?? result.actionItems?.[0]?.text ?? result.reminders?.[0]?.title;
  return (first && stripMarkdown(first)) || null;
}

/**
 * The start of the notes as plain prose, cut on a word boundary. Markdown markers come off:
 * the notes box writes them now, and a row reading "# AWS - Met **Sarah**" is noise.
 */
export function captureExcerpt(sourceText: string, max = 160): string {
  const flat = stripMarkdown(sourceText);
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** One mention surfaced by `parseBulkCaptureNotes`, echoed through the panel's done step. */
export type PreviewMention = { text: string; context: string | null; nearPerson: string | null; contactId: string | null; confidence: number; matchedBy: MentionMatchedBy | null };

export const DEFAULT_FOLLOW_UP_WINDOW_DAYS = 14;

/**
 * How soon to follow up, by how close you are. The review card no longer asks for a day
 * count: closeness is the one number the person sets, and the cadence falls out of it.
 * Closer people get shorter windows — a mentor you saw this week should not sit for six
 * months, and someone you barely know does not need a fortnightly nudge.
 */
export const FOLLOW_UP_DAYS_BY_CLOSENESS: Readonly<Record<1 | 2 | 3 | 4 | 5, number>> = {
  5: 14,
  4: 30,
  3: 60,
  2: 90,
  1: 180,
};

const MAX_AI_FOLLOW_UP_DAYS = 365;

/**
 * The follow-up window for one person, in order of what actually knows best:
 *
 *   1. a cadence the person STATED ("check in monthly") — they said the interval out loud
 *   2. the model's suggestion when the notes implied a timeframe ("call her next week" → 7)
 *   3. the closeness table, which is what we assume when the notes said nothing
 *
 * Cadence outranks the model deliberately. The model's number is an inference drawn from the
 * same sentence the cadence was copied verbatim out of, so when the two disagree it is the
 * inference that is wrong.
 */
export function followUpDaysFor(
  closeness: number | null | undefined,
  aiDays: number | null | undefined,
  cadenceDays?: number | null
): number {
  if (typeof cadenceDays === "number" && Number.isFinite(cadenceDays)) {
    const days = Math.round(cadenceDays);
    if (days >= 1 && days <= MAX_AI_FOLLOW_UP_DAYS) return days;
  }
  if (typeof aiDays === "number" && Number.isFinite(aiDays)) {
    const days = Math.round(aiDays);
    if (days >= 1 && days <= MAX_AI_FOLLOW_UP_DAYS) return days;
  }
  const level = clampLevel(closeness);
  return level ? FOLLOW_UP_DAYS_BY_CLOSENESS[level] : DEFAULT_FOLLOW_UP_WINDOW_DAYS;
}

/**
 * Whether an accepted person gets a follow-up reminder at all. Decided here rather than
 * with a checkbox: the model already said whether the notes call for a follow-up, and
 * closeness plus relevance-to-goals say whether the relationship is worth keeping warm.
 *
 *   - the notes themselves recommend a follow-up → yes, whatever the scores
 *   - goals were scored (relevance is a number): yes when either score is a 5, or the two
 *     together reach 6 — so a real conversation with someone plausibly useful (3 + 3)
 *     qualifies and a one-off met-once tangent (2 + 2) does not
 *   - no goals on file (relevance null): yes from "real conversation" up
 */
export function shouldCreateFollowUp(
  closeness: number | null | undefined,
  relevance: number | null | undefined,
  aiRecommends: boolean
): boolean {
  if (aiRecommends) return true;
  const c = clampLevel(closeness) ?? 2;
  const r = clampLevel(relevance);
  if (r == null) return c >= 3;
  if (c === 5 || r === 5) return true;
  return c + r >= 6;
}

function clampLevel(value: number | null | undefined): 1 | 2 | 3 | 4 | 5 | null {
  if (value == null || !Number.isFinite(value)) return null;
  const n = Math.round(value);
  return (n < 1 ? 1 : n > 5 ? 5 : n) as 1 | 2 | 3 | 4 | 5;
}
export const NOTE_INTERACTION_EXTERNAL_ID_PREFIX = "notes:";

/** Re-pasting the same note for the same contact must not log a second interaction. */
export function noteInteractionExternalId(sourceHash: string, contactId: string) {
  return `${NOTE_INTERACTION_EXTERNAL_ID_PREFIX}${sourceHash}:${contactId}`;
}

export function windowDueDate(anchor: Date, days = DEFAULT_FOLLOW_UP_WINDOW_DAYS) {
  const d = new Date(anchor);
  d.setDate(d.getDate() + days);
  return atLocalNoon(d);
}

/**
 * A date Orbit chose, counted from the day the note is about, once that day has been and gone: a note
 * about an August meeting saved in December would otherwise create work that is already overdue. The
 * same number of days is counted from today instead. A date the note states is never moved.
 */
export function windowFromToday(due: Date, anchor: Date, today: Date): Date {
  if (planDayKey(due) >= planDayKey(today)) return due;
  return windowDueDate(today, Math.round((due.getTime() - anchor.getTime()) / 86_400_000));
}

/**
 * The day a draft is told apart by, so the same note saved again on another day adds nothing. An
 * undated promise is due a few days from whenever the note is read, so it goes by the note's day.
 */
export function draftDay<T extends { dueDate: Date; dateBasis: ReminderDateBasis | null }>(d: T, anchor: Date): Date {
  return d.dateBasis === "vague" ? anchor : d.dueDate;
}

export function emptyNoteBatchResult(): NoteBatchResult {
  return {
    participants: [],
    mentions: [],
    unresolvedMentions: [],
    actionItems: [],
    reminders: [],
    opportunities: [],
    skipped: { relative: 0, unverifiable: 0, past: 0, duplicate: 0 },
  };
}

export function normalizeTitle(s: string) {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

export function titlesCollide(a: string, b: string) {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  return Boolean(na) && Boolean(nb) && (na === nb || na.includes(nb) || nb.includes(na));
}

/**
 * Words that say when or to whom, not what. "Follow up with Priya next week about the PM
 * role" and "Follow up with Priya about the PM role" are one task; the difference is timing.
 */
const TITLE_NOISE = new Set([
  "a", "an", "the", "to", "with", "about", "for", "on", "of", "and", "re", "at", "in", "by", "up",
  "my", "me", "her", "his", "him", "their", "them", "she", "he", "they", "it",
  "next", "this", "week", "weeks", "month", "today", "tomorrow", "soon", "later",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

function titleWords(s: string): Set<string> {
  return new Set(
    normalizeTitle(s)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !TITLE_NOISE.has(w))
  );
}

/**
 * The same thing to do, worded differently: substring-equal (the old `titlesCollide`
 * rule), or at least 80% of the shorter title's content words appear in the longer one.
 */
export function titlesNearDuplicate(a: string, b: string): boolean {
  if (titlesCollide(a, b)) return true;
  const wa = titleWords(a);
  const wb = titleWords(b);
  if (!wa.size || !wb.size) return false;
  const [small, large] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  let shared = 0;
  for (const w of small) if (large.has(w)) shared += 1;
  return shared / small.size >= 0.8;
}

const CHECK_IN_PREFIX = /^check in with [^:]+:\s*/i;

function reminderTitleKey(title: string): string {
  return title.replace(CHECK_IN_PREFIX, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * The same reminder worded twice across notes: equal once case, punctuation and a leading
 * "Check in with <name>:" are dropped. Exact on purpose: callers have already matched the
 * person, and a fuzzier rule would swallow a genuinely different task.
 */
export function isNearDuplicateReminder(existingTitle: string, newTitle: string): boolean {
  const key = reminderTitleKey(newTitle);
  return key !== "" && key === reminderTitleKey(existingTitle);
}

/**
 * One follow-up drafted twice within a capture: the dates pass and the promises pass read the
 * same sentence, and their overlap check is substring-only. Same person, same day, the same
 * date phrase quoted from the note, and titles that say the same thing (`titlesNearDuplicate`)
 * keep only the first. The title test is what lets "send my resume by Friday" and "intro her
 * to the design team by Friday" both stand. A row with no phrase (an implied step) is never
 * dropped here.
 */
export function dropSamePhraseRepeats<T extends { title: string; rawDatePhrase: string | null }>(
  rows: readonly T[],
  contactOf: (row: T) => string | null,
  dayOf: (row: T) => string
): T[] {
  const kept: T[] = [];
  for (const row of rows) {
    const phrase = normalizeTitle(row.rawDatePhrase ?? "");
    const repeat =
      phrase !== "" &&
      kept.some(
        (k) =>
          normalizeTitle(k.rawDatePhrase ?? "") === phrase &&
          dayOf(k) === dayOf(row) &&
          contactOf(k) === contactOf(row) &&
          titlesNearDuplicate(k.title, row.title)
      );
    if (!repeat) kept.push(row);
  }
  return kept;
}

/** How far after a window reminder's default date a dated commitment may land and still replace it. */
export const SUPERSEDE_AFTER_DAYS = 7;

/**
 * The save's collision rule, shared with the review's reminder count. A `window` draft (an
 * action item or the fallback follow-up) carries a date Orbit chose, not one the user said,
 * so it yields to a dated draft for the same contact with a near-duplicate title whose date
 * is earlier than the window date or at most `SUPERSEDE_AFTER_DAYS` after it. The audit's
 * pair — Sep 21 from "next week" against the Sep 29 default — is 8 days EARLIER, which is
 * why this is not a symmetric window. Dated drafts are never dropped here. `dueOf` is the day a
 * draft will really be due, when that is not the day counted from the note (`windowFromToday`).
 */
export function dropSupersededWindowDrafts<
  T extends { title: string; dueDate: Date; dateBasis: ReminderDateBasis | null }
>(drafts: readonly T[], contactOf: (d: T) => string | null, dueOf: (d: T) => Date = (d) => d.dueDate): T[] {
  const limitMs = SUPERSEDE_AFTER_DAYS * 86_400_000;
  return drafts.filter((d) => {
    if (d.dateBasis !== "window") return true;
    return !drafts.some(
      (other) =>
        other !== d &&
        other.dateBasis !== "window" &&
        contactOf(other) === contactOf(d) &&
        titlesNearDuplicate(other.title, d.title) &&
        dueOf(other).getTime() - dueOf(d).getTime() <= limitMs
    );
  });
}

export type PlannedReminder = {
  kind: "action_item" | "dated" | "follow_up";
  /** Which participant, by place in the list: contacts have no ids before the save, and two can share a name. */
  contactKey: string | null;
  title: string;
  dueDate: Date;
  dateBasis: ReminderDateBasis;
};
export type ReminderPlanParticipant = {
  name: string | null;
  actionItems: readonly string[];
  createReminder: boolean;
  followUpDays: number | null;
  followUpTitle: string | null;
};
export type ReminderPlanCommitment = { title: string; dueDateIso: string; dateBasis: ReminderDateBasis; personName: string | null };

/**
 * The title a reminder is told apart by. Two people owed the same thing on the same day ("Follow up
 * with Alex", twice) are two reminders, so there it says whose it is. Otherwise the plain title, as
 * it always was: the hashes already stored must keep matching.
 */
export function ownedTitles<T extends { title: string }>(drafts: readonly T[], dayOf: (d: T) => string, ownerOf: (d: T) => string | null): (d: T) => string {
  const keyOf = (d: T) => `${dayOf(d)}|${d.title.trim().toLowerCase()}`;
  const owners = new Map<string, Set<string>>();
  for (const d of drafts) {
    const owner = ownerOf(d);
    if (owner) owners.set(keyOf(d), (owners.get(keyOf(d)) ?? new Set()).add(owner));
  }
  return (d) => (ownerOf(d) && (owners.get(keyOf(d))?.size ?? 0) > 1 ? `${d.title}|${ownerOf(d)}` : d.title);
}

/** Mirrors `MAX_ACTION_ITEMS_PER_INTERACTION` in src/lib/action-items.ts, which reaches @/db and cannot be imported here. */
const PLAN_MAX_ACTION_ITEMS = 10;

/** "Priya" names "Priya Raman", and the other way round; case, accents and spacing don't matter. */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [nameKey(a), nameKey(b)];
  return Boolean(x && y) && (x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `));
}

/**
 * Which of `people` a name in the notes can mean, by index: whoever is called exactly that, else
 * whoever it is short for. More than one is for the caller to leave alone, never to guess.
 */
export function whoIsNamed(people: readonly (string | null | undefined)[], name: string | null | undefined): number[] {
  const fits = people.flatMap((p, i) => (sameName(p, name) ? [i] : []));
  const exact = fits.filter((i) => nameKey(people[i]) === nameKey(name));
  return exact.length ? exact : fits;
}

export function planNameKey(name: string | null | undefined): string | null {
  return name?.trim().toLowerCase() || null;
}
function planIsoNoon(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}
function planDayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Every reminder `saveNoteBatch` would write for a fresh batch, without a database: step 1a
 * (one window reminder per distinct action item), step 2 (dated commitments, bound to a
 * participant by name), step 3 (the fallback follow-up for a person with no other draft),
 * step 4 (`dropSupersededWindowDrafts`) and step 5's itemHash de-duplication. Meeting digest
 * items are not planned; callers add their tick count. `smoke-capture-reminder-count`
 * proves this equals what the save writes.
 */
export function planReminders(input: {
  anchorIso: string;
  participants: readonly ReminderPlanParticipant[];
  commitments: readonly ReminderPlanCommitment[];
  /** Read from the clock when left out: this runs in the user's own browser. */
  today?: Date;
}): PlannedReminder[] {
  const anchor = planIsoNoon(input.anchorIso);
  const today = input.today ?? new Date();
  const keyOf = (p: ReminderPlanParticipant, i: number) => (planNameKey(p.name) ? String(i) : null);
  /** Who a commitment's name means; null when two people here share it. */
  const byName = new Map<string, string | null>();
  for (const [i, p] of input.participants.entries()) {
    const name = planNameKey(p.name);
    if (name) byName.set(name, byName.has(name) ? null : String(i));
  }
  const drafts: PlannedReminder[] = [];

  for (const [i, p] of input.participants.entries()) {
    const key = keyOf(p, i);
    const seen = new Set<string>();
    for (const raw of p.actionItems) {
      const text = raw.replace(/^ +| +$/g, "");
      const lowered = text.toLowerCase();
      if (!text || seen.has(lowered)) continue;
      if (seen.size >= PLAN_MAX_ACTION_ITEMS) break;
      seen.add(lowered);
      drafts.push({ kind: "action_item", contactKey: key, title: text, dueDate: windowDueDate(anchor), dateBasis: "window" });
    }
  }
  for (const c of input.commitments) {
    drafts.push({ kind: "dated", contactKey: byName.get(planNameKey(c.personName) ?? "") ?? null, title: c.title, dueDate: planIsoNoon(c.dueDateIso), dateBasis: c.dateBasis });
  }
  for (const [i, p] of input.participants.entries()) {
    const key = keyOf(p, i);
    if (!p.createReminder || !key || drafts.some((d) => d.contactKey === key)) continue;
    drafts.push({
      kind: "follow_up",
      contactKey: key,
      title: p.followUpTitle || `Follow up with ${p.name}`,
      dueDate: windowDueDate(anchor, p.followUpDays || DEFAULT_FOLLOW_UP_WINDOW_DAYS),
      dateBasis: "window",
    });
  }

  const hashes = new Set<string>();
  const dueOf = (d: PlannedReminder) => (d.dateBasis === "window" ? windowFromToday(d.dueDate, anchor, today) : d.dueDate);
  const kept = dropSupersededWindowDrafts(drafts, (d) => d.contactKey, dueOf);
  const ownedTitle = ownedTitles(kept.filter((d) => d.kind !== "action_item"), (d) => planDayKey(draftDay(d, anchor)), (d) => d.contactKey);
  return kept
    .filter((d) => {
      if (d.kind === "action_item") return true;
      const hash = `${planDayKey(draftDay(d, anchor))}|${ownedTitle(d).trim().toLowerCase()}`;
      if (hashes.has(hash)) return false;
      hashes.add(hash);
      return true;
    })
    .map((d) => ({ ...d, dueDate: dueOf(d) }));
}

/**
 * Picks which parsed item (if any) should be locked to a known contact when the bulk
 * notes panel is opened from that contact's profile (`lockedParticipantId`). Pure so it
 * can be unit-smoked without a model: duplicate-id match wins, then a case-insensitive
 * name match, then — only when nothing else can be reasonably confident, exactly one
 * parsed participant — that lone item. Returns the item's `key`, or null when no item
 * should be locked.
 */
export function pickLockedParticipant(
  items: { key: string; name: string | null; duplicateIds: string[] }[],
  locked: { id: string; name: string }
): string | null {
  const byDuplicate = items.find((item) => item.duplicateIds.includes(locked.id));
  if (byDuplicate) return byDuplicate.key;

  const lockedName = locked.name.trim().toLowerCase();
  const byName = items.find((item) => (item.name || "").trim().toLowerCase() === lockedName);
  if (byName) return byName.key;

  if (items.length === 1) return items[0].key;

  return null;
}

/**
 * Folds the locked-profile participant into `hints.seedPeople` alongside whatever
 * `.ics`/`.eml` ingestion (or a prior call) already put there, rather than replacing
 * that list outright — a naive overwrite would silently drop real attendees. The
 * de-dupe is case/whitespace-insensitive on name so re-deriving hints for the same
 * lock doesn't pile up duplicate seed entries.
 */
export function withLockedSeedPerson(
  hints: CaptureParseHints | null,
  name: string
): CaptureParseHints {
  const existing = hints?.seedPeople ?? [];
  const normalized = name.trim().toLowerCase();
  const already = existing.some(
    (p) => (p.name ?? "").trim().toLowerCase() === normalized
  );
  return {
    ...hints,
    seedPeople: already ? existing : [...existing, { name }],
  };
}
